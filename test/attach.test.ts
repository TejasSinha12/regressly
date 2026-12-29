import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { mediaType, type Attachment } from "../src/attach.js";
import { cacheKey } from "../src/cache.js";
import { suitesAtRef } from "../src/git.js";
import { judgeRequest } from "../src/judge.js";
import { anthropicProvider, openaiCompatibleProvider } from "../src/providers.js";
import { requestOf } from "../src/run.js";
import { parseSuite, type ReadText } from "../src/suite.js";

const exec = promisify(execFile);
const base64 = (bytes: string) => Buffer.from(bytes, "latin1").toString("base64");
const PNG = base64("\x89PNG\r\n\x1a\nthe first photo");
const JPG = base64("\xff\xd8\xff\xe0a photo");
const PDF = base64("%PDF-1.7 a contract");
const photo: Attachment = { name: "a.png", type: "image/png", data: PNG };

const files: Record<string, string> = { "regressly/a.png": PNG, "regressly/photos/b.jpg": JPG, "regressly/c.pdf": PDF, "regressly/notes.txt": base64("just text") };
const read: ReadText = (path, encoding) => {
  if (path === "regressly/q.csv") return "photo,expected\na.png,lamp\nphotos/b.jpg,chair\n,nothing\n";
  if (encoding !== "base64" || !files[path]) throw new Error("ENOENT");
  return files[path];
};
const suite = (yaml: string) => parseSuite(yaml, "regressly/bot.yaml", { read });
const names = (yaml: string) => suite(yaml).cases.map((c) => (c.attachments ?? []).map((a) => `${a.name} ${a.type}`));

describe("attach", () => {
  it("knows a file by its bytes, not its name", () => {
    expect([PNG, JPG, PDF, base64("GIF89a.."), base64("RIFF\x01\x02\x03\x04WEBPVP8 ")].map(mediaType)).toEqual(["image/png", "image/jpeg", "application/pdf", "image/gif", "image/webp"]);
    expect(mediaType(base64("version https://git-lfs.github.com/spec/v1"))).toBeUndefined();
    expect(mediaType("")).toBeUndefined();
  });

  it("sends the file's list with every case, unless the case has its own", () => {
    const yaml = `prompt: What is it?\nattach: a.png\nexpect: [{ max-words: 9 }]\ncases:\n  - name: shared\n  - { name: own, attach: [photos/b.jpg, c.pdf] }\n  - { name: none, attach: [] }\n`;
    expect(names(yaml)).toEqual([["a.png image/png"], ["b.jpg image/jpeg", "c.pdf application/pdf"], []]);
    expect(requestOf(suite(yaml), suite(yaml).cases[0]).attachments).toEqual([photo]);
    expect(requestOf(suite(yaml), suite(yaml).cases[2])).not.toHaveProperty("attachments");
  });

  it("takes the path from a CSV column, and a row without one has no file", () => {
    expect(names('prompt: What is it?\nattach: "{{photo}}"\nexpect: [{ icontains: "{{expected}}" }]\ncases: { file: q.csv }\n')).toEqual([["a.png image/png"], ["b.jpg image/jpeg"], []]);
  });

  it("says what is wrong with a file", () => {
    const one = (attach: string) => () => suite(`prompt: hi\ncases: [{ name: x, attach: ${attach}, expect: [{ contains: a }] }]`);
    expect(one("missing.png")).toThrow('regressly/bot.yaml, case "x": "attach" points to missing.png, which could not be read');
    expect(one("notes.txt")).toThrow(/notes\.txt is not a PNG, JPEG, GIF, WebP or PDF file\. For a text file, use a var/);
    expect(one("https://example.com/a.png")).toThrow(/takes files, not addresses/);
    expect(one("../../secret.png")).toThrow(/outside the project folder/);
    expect(one("'{{photo}}'")).toThrow(/"attach" uses \{\{photo\}\}/);
    expect(one("{ file: a.png }")).toThrow(/must be an image or PDF file/);
  });

  it("goes to OpenAI-compatible servers before the text, a PDF with its name", async () => {
    let body: any;
    const fetchImpl = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ choices: [{ message: { content: "a lamp" } }] }));
    }) as unknown as typeof fetch;
    const request = { prompt: "What is it?", temperature: 0, maxTokens: 10 };
    const provider = openaiCompatibleProvider("openai:x", "x", "http://test/v1", "k", fetchImpl);
    await provider.complete({ ...request, attachments: [photo, { name: "c.pdf", type: "application/pdf", data: PDF }] });
    expect(body.messages[0].content).toEqual([
      { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
      { type: "file", file: { filename: "c.pdf", file_data: `data:application/pdf;base64,${PDF}` } },
      { type: "text", text: "What is it?" },
    ]);
    await provider.complete(request);
    expect(body.messages[0].content).toBe("What is it?");
  });

  describe("in an earlier message of a chat", () => {
    const chat = (rest: string) => `prompt: And the tax?\nexpect: [{ max-words: 9 }]\n${rest}`;
    const turn = "history:\n  - { user: 'Read {{what}}.', attach: '{{photo}}' }\n  - assistant: Done.\n";
    const both = chat(`${turn}cases:\n  - { name: shared, vars: { what: it, photo: a.png } }\n  - { name: no photo, vars: { what: it, photo: "" } }\n  - { name: own, history: [{ user: See, attach: [photos/b.jpg, c.pdf] }, { assistant: Yes }], attach: a.png }\n`);
    const requests = () => suite(both).cases.map((c) => requestOf(suite(both), c));

    it("belongs to that message, and its path can use the case's vars", () => {
      expect(requests()[0].history).toEqual([{ role: "user", content: "Read it.", attachments: [photo] }, { role: "assistant", content: "Done." }]);
      expect(requests()[1].history).toEqual([{ role: "user", content: "Read it." }, { role: "assistant", content: "Done." }]);
      expect(requests()[2].history![0].attachments!.map((a) => a.name)).toEqual(["b.jpg", "c.pdf"]);
      expect(requests()[2].attachments).toEqual([photo]);
    });

    it("says which message has a mistake", () => {
      const one = (history: string) => () => suite(chat(`cases: [{ name: x, history: ${history} }]`));
      expect(one("[{ user: a, attach: no.png }, { assistant: b }]")).toThrow('case "x", history message 1: "attach" points to no.png');
      expect(one("[{ user: a }, { assistant: b, attach: a.png }]")).toThrow(/history message 2: "attach" goes with a user's message/);
      expect(one("[{ attach: a.png }, { assistant: b }]")).toThrow(/history message 1: "history" must be a list/);
    });

    it("is sent there by both kinds of providers, and only as the API knows it", async () => {
      const sent: any[] = [];
      const fetchImpl = (async (_: unknown, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({ choices: [{ message: { content: "2" } }], content: [{ type: "text", text: "2" }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch;
      await openaiCompatibleProvider("openai:x", "x", "http://test/v1", "k", fetchImpl).complete(requests()[0]);
      await anthropicProvider("claude-haiku-5-5", new Anthropic({ apiKey: "test", fetch: fetchImpl })).complete(requests()[0]);
      const rest = [{ role: "assistant", content: "Done." }, { role: "user", content: "And the tax?" }];
      expect(sent[0].messages).toEqual([{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }, { type: "text", text: "Read it." }] }, ...rest]);
      expect(sent[1].messages).toEqual([{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }, { type: "text", text: "Read it." }] }, ...rest]);
    });

    it("changes the key of a saved answer only when there is a file", () => {
      const [withPhoto, without] = requests();
      expect(cacheKey("openai:x", withPhoto)).not.toBe(cacheKey("openai:x", without));
      const newer = { ...withPhoto, history: [{ ...withPhoto.history![0], attachments: [{ ...photo, data: JPG }] }, withPhoto.history![1]] };
      expect(cacheKey("openai:x", newer)).not.toBe(cacheKey("openai:x", withPhoto));
      expect(cacheKey("openai:x", { ...without, history: without.history!.map((t) => ({ ...t, attachments: [] })) })).toBe(cacheKey("openai:x", without));
    });

    it("is seen by the judge, before the question's own files", () => {
      const r = requests()[2];
      const asked = judgeRequest("is right", r.prompt, "2", r.history, [], [], r.attachments);
      expect(asked.attachments!.map((a) => a.name)).toEqual(["b.jpg", "c.pdf", "a.png"]);
      expect(asked.prompt).toContain("user (sent b.jpg, c.pdf): See");
      expect(asked.prompt).toContain("You see the 2 files of the earlier messages too, first: b.jpg, c.pdf.");
    });
  });

  it("is part of what a saved answer is found by", () => {
    const request = { prompt: "What is it?", temperature: 0, maxTokens: 10 };
    const key = (data: string) => cacheKey("openai:x", { ...request, attachments: [{ ...photo, data }] });
    expect(key(PNG)).toBe(key(PNG));
    expect(key(PNG)).not.toBe(key(base64("\x89PNG\r\n\x1a\na new photo")));
    expect(cacheKey("openai:x", request)).toBe(cacheKey("openai:x", { ...request, attachments: [] }));
  });

  it("is seen by the judge too", () => {
    const r = judgeRequest("names the object", "What is it?", "A lamp.", [], [], [], [photo]);
    expect(r.attachments).toEqual([photo]);
    expect(r.prompt).toContain("The question came with this file, which you see too: a.png.");
    expect(judgeRequest("x", "q", "a")).not.toHaveProperty("attachments");
  });

  it("is read at the other commit by --compare main, and shown by --list without its bytes (built)", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-attach-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "regressly/a.png"), Buffer.from(PNG, "base64"));
    await writeFile(join(repo, "regressly/bot.yaml"), "model: openai:x\nprompt: What is it?\ncases: [{ name: lamp, attach: a.png, expect: [{ contains: lamp }] }]\n");
    await git("add", "-A");
    await git("commit", "-qm", "first");
    await writeFile(join(repo, "regressly/a.png"), Buffer.from(base64("\x89PNG\r\n\x1a\nanother"), "base64"));
    const [old] = await suitesAtRef("main", ["regressly"], repo);
    expect(old.cases[0].attachments).toEqual([photo]);

    const list = async (...args: string[]) => (await exec("node", [resolve("dist/cli.js"), "test", "--list", ...args], { cwd: repo })).stdout;
    const text = await list("--verbose");
    expect(text).toContain("user attached\n      a.png (image/png, 15 bytes)");
    expect(text).toContain("plus 1 image or PDF and what the model writes");
    expect(JSON.parse(await list("--verbose", "--json"))[0].cases[0].request.attachments).toEqual([{ name: "a.png", type: "image/png", bytes: 15 }]);
  });
});
