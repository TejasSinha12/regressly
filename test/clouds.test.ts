import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vertexProvider } from "../src/clouds.js";
import { providerFor } from "../src/providers.js";
import { withPrice } from "../src/run.js";

const request = { system: "Be brief.", prompt: "Hi", temperature: 0, maxTokens: 100, effort: "low" as const };
const answer = { id: "msg_1", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "Hello!" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };

/** A cloud that remembers what it was asked, and answers this. */
function cloud(body: unknown = answer, status = 200) {
  const asked: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
  const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const r = new Request(url, init);
    asked.push({ url: decodeURIComponent(r.url), auth: r.headers.get("authorization"), body: JSON.parse(await r.text()) });
    return Response.json(body, { status });
  }) as typeof fetch;
  return { fake, asked };
}
const aws = { AWS_REGION: "eu-west-1", AWS_BEARER_TOKEN_BEDROCK: "key\n" };

describe("bedrock: models", () => {
  it("asks Claude at the address its id belongs to", async () => {
    const { fake, asked } = cloud();
    const out = await providerFor("bedrock:us.anthropic.claude-haiku-5-5", aws, fake).complete(request);
    expect(out).toMatchObject({ text: "Hello!", inputTokens: 10, outputTokens: 5 });
    // Bedrock's prices are its own: none is made up, and the user's counts
    expect(out.cost).toBeUndefined();
    expect(withPrice("bedrock:us.anthropic.claude-haiku-5-5", out, { "bedrock:us.anthropic.claude-haiku-5-5": { input: 1e5, output: 0 } }).cost).toBe(1);
    await providerFor("bedrock:anthropic.claude-opus-5-5", aws, fake).complete(request);
    await providerFor("bedrock:anthropic.claude-haiku-4-5-20251001-v1:0", aws, fake).complete(request);
    expect(asked.map((a) => `${a.auth} ${a.url}`)).toEqual([
      "Bearer key https://bedrock-runtime.eu-west-1.amazonaws.com/model/us.anthropic.claude-haiku-5-5/invoke",
      "Bearer key https://bedrock-mantle.eu-west-1.api.aws/anthropic/v1/messages",
      "Bearer key https://bedrock-runtime.eu-west-1.amazonaws.com/model/anthropic.claude-haiku-4-5-20251001-v1:0/invoke",
    ]);
    expect(asked[0].body).toMatchObject({ system: "Be brief.", output_config: { effort: "low" } });
    expect(asked[1].body).toMatchObject({ model: "anthropic.claude-opus-5-5" });
    // Haiku 4.5 has no effort setting, whatever a cloud calls it
    expect(asked[2].body).not.toHaveProperty("output_config");
  });

  it("asks other models at the OpenAI-compatible address", async () => {
    const { fake, asked } = cloud({ choices: [{ message: { content: "Hello!" } }] });
    expect((await providerFor("bedrock:openai.gpt-oss-120b-1:0", aws, fake).complete(request)).text).toBe("Hello!");
    expect(asked[0]).toMatchObject({ url: "https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1/chat/completions", auth: "Bearer key", body: { model: "openai.gpt-oss-120b-1:0" } });
  });

  it("says what is missing or wrong", async () => {
    expect(() => providerFor("bedrock:anthropic.claude-opus-5-5", {})).toThrow(/^Set AWS_REGION/);
    expect(() => providerFor("bedrock:openai.gpt-oss-120b-1:0", { AWS_REGION: "x" })).toThrow(/AWS_BEARER_TOKEN_BEDROCK/);
    expect(() => providerFor("bedrock:arn:aws:bedrock:us-east-1:1:application-inference-profile/abc", aws)).toThrow(/doesn't say which model/);
    const ask = (status: number) => providerFor("bedrock:us.anthropic.claude-x", aws, cloud({ message: "no" }, status).fake).complete(request);
    await expect(ask(403)).rejects.toThrow(/^Amazon Bedrock does not let you use "us.anthropic.claude-x": .*no.*AWS credentials/);
    await expect(ask(404)).rejects.toThrow(/has no model called "us.anthropic.claude-x".*your region/);
    await expect(ask(400)).rejects.toThrow(/^Amazon Bedrock rejected the request: .*no/);
  });
});

describe("vertex: models", () => {
  const cwd = process.cwd();
  afterEach(() => process.chdir(cwd));

  it("asks Claude in the user's project", async () => {
    const { fake, asked } = cloud();
    const google = { projectId: "p1", getRequestHeaders: async () => new Headers({ authorization: "Bearer g" }) } as unknown as Parameters<typeof vertexProvider>[3];
    const ask = (model: string, env = {}) => vertexProvider(model, env, fake, google).complete(request);
    expect(await ask("claude-opus-5-5", { ANTHROPIC_VERTEX_PROJECT_ID: "p2" })).toMatchObject({ text: "Hello!" });
    await ask("claude-haiku-4-5@20251001", { CLOUD_ML_REGION: "us-east5" });
    expect(asked.map((a) => `${a.auth} ${a.url}`)).toEqual([
      "Bearer g https://aiplatform.googleapis.com/v1/projects/p2/locations/global/publishers/anthropic/models/claude-opus-5-5:rawPredict",
      "Bearer g https://us-east5-aiplatform.googleapis.com/v1/projects/p1/locations/us-east5/publishers/anthropic/models/claude-haiku-4-5@20251001:rawPredict",
    ]);
    expect(asked[1].body).not.toHaveProperty("output_config");
  });

  it("says what is missing", async () => {
    expect(() => providerFor("vertex:gemini-3-pro", {})).toThrow(/use gemini:gemini-3-pro/);
    const nobody = { projectId: "p1", getRequestHeaders: async () => Promise.reject(new Error("no login")) } as unknown as Parameters<typeof vertexProvider>[3];
    await expect(vertexProvider("claude-opus-5-5", {}, cloud().fake, nobody).complete(request)).rejects.toThrow(/^Could not call Google Vertex AI: .*gcloud auth application-default login/);
  }, 20_000);

  it("finds the package also when the project has none of its own", async () => {
    process.chdir(mkdtempSync(join(tmpdir(), "regressly-cloud-")));
    const { fake } = cloud();
    expect((await providerFor("bedrock:anthropic.claude-opus-5-5", aws, fake).complete(request)).text).toBe("Hello!");
  });
});
