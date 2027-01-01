import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { anthropicProvider, openaiCompatibleProvider, ProviderError, type Provider } from "./providers.js";

/**
 * Anthropic's SDK for a cloud. It brings the cloud's own libraries along, which most people don't need, so it isn't installed
 * with regressly. The project's own copy is used: an app on that cloud usually has it.
 */
async function sdk<T>(name: string, kind: string): Promise<T> {
  // the project's copy is found as its require() finds it, and then the names can be under "default"
  const all = (module: T & { default?: T }) => ({ ...module.default, ...module }) as T;
  const missing = (error: unknown) => /MODULE_NOT_FOUND/.test(String((error as { code?: unknown }).code)) && (error as Error).message.includes(name);
  try {
    return all(await import(pathToFileURL(createRequire(join(process.cwd(), "package.json")).resolve(name)).href));
  } catch (error) {
    if (!missing(error)) throw error;
  }
  try {
    return all(await import(name));
  } catch (error) {
    if (!missing(error)) throw error;
    throw new ProviderError(`Claude as a ${kind}: model needs one more package. Install it in this project: npm install --save-dev ${name}`);
  }
}

/**
 * Models on Amazon Bedrock, by the id Bedrock has for them. Claude goes through Anthropic's SDK, which takes a Bedrock API key or
 * the AWS credentials of the machine. The others answer at Bedrock's OpenAI-compatible address, which here needs the API key.
 *
 * Claude has two addresses there. Ids with a region or a version ("us.anthropic.claude-sonnet-5-6", "...-v1:0") belong to
 * bedrock-runtime; "anthropic.claude-opus-5-5" alone is how the newer bedrock-mantle names it.
 */
export function bedrockProvider(model: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Provider {
  const region = env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim();
  const apiKey = env.AWS_BEARER_TOKEN_BEDROCK?.trim() || undefined;
  if (!region) throw new ProviderError("Set AWS_REGION (e.g. us-east-1) to use bedrock: models.");
  if (model.startsWith("arn:") && !model.includes("anthropic.")) {
    throw new ProviderError(`An ARN doesn't say which model is behind it. Write the model's id or its inference profile, e.g. bedrock:us.anthropic.claude-haiku-5-5`);
  }
  if (!model.includes("anthropic.")) {
    if (!apiKey) throw new ProviderError("Set AWS_BEARER_TOKEN_BEDROCK (a Bedrock API key) to use bedrock: models other than Claude.");
    return openaiCompatibleProvider(`bedrock:${model}`, model, `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`, apiKey, fetchImpl);
  }
  const mantle = /^anthropic\.(?!.*-v\d+(?::\d+)?$)/.test(model);
  return anthropicProvider(model, undefined, {
    kind: "bedrock",
    name: "Amazon Bedrock",
    async connect() {
      const { AnthropicBedrock, AnthropicBedrockMantle } = await sdk<typeof import("@anthropic-ai/bedrock-sdk")>("@anthropic-ai/bedrock-sdk", "bedrock");
      const options = { awsRegion: region, apiKey, fetch: fetchImpl };
      return mantle ? new AnthropicBedrockMantle(options) : new AnthropicBedrock(options);
    },
    rejected: "Check AWS_BEARER_TOKEN_BEDROCK or your AWS credentials, and that your account has access to the model.",
    missing: "Set AWS_BEARER_TOKEN_BEDROCK, or sign in to AWS (aws sso login, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY).",
  });
}

type VertexAuth = NonNullable<ConstructorParameters<typeof import("@anthropic-ai/vertex-sdk").AnthropicVertex>[0]>["authClient"];

/** Claude on Google Cloud's Vertex AI, with the machine's Google credentials. Other models there have no address of this kind. */
export function vertexProvider(model: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, authClient?: VertexAuth): Provider {
  if (!model.startsWith("claude-")) throw new ProviderError(`vertex: models are Claude's, e.g. vertex:claude-opus-5-5. For Gemini, use gemini:${model}`);
  const region = env.CLOUD_ML_REGION?.trim() || "global";
  const projectId = env.ANTHROPIC_VERTEX_PROJECT_ID?.trim() || env.GOOGLE_CLOUD_PROJECT?.trim() || undefined;
  return anthropicProvider(model, undefined, {
    kind: "vertex",
    name: "Google Vertex AI",
    async connect() {
      const { AnthropicVertex } = await sdk<typeof import("@anthropic-ai/vertex-sdk")>("@anthropic-ai/vertex-sdk", "vertex");
      return new AnthropicVertex({ region, projectId, fetch: fetchImpl, authClient });
    },
    rejected: "Check that your Google account may use the model in this project.",
    missing: "Sign in with: gcloud auth application-default login. Set ANTHROPIC_VERTEX_PROJECT_ID if the project isn't found.",
  });
}
