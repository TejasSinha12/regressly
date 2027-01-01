import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { isExec } from "./exec.js";
import { HOSTED } from "./providers.js";
import { findSuiteFiles, parseSuite } from "./suite.js";

/** The secrets each provider's key is kept in. A local Ollama has none, and can't be reached from GitHub's machines. */
const KEYS: Record<string, string | string[]> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", azure: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"], bedrock: ["AWS_BEARER_TOKEN_BEDROCK", "AWS_REGION"], vertex: "ANTHROPIC_VERTEX_PROJECT_ID", ...Object.fromEntries(Object.entries(HOSTED).map(([kind, { key }]) => [kind, key])) };

/** Anthropic's package for a cloud, which isn't part of regressly. */
const packageOf = (model: string) => (model.startsWith("vertex:") ? "@anthropic-ai/vertex-sdk" : /^bedrock:.*anthropic\./.test(model) ? "@anthropic-ai/bedrock-sdk" : undefined);

/** The line that says a workflow is ours to write again. */
export const WRITTEN_BY = "# Written by: regressly init --ci.";

/** A path as GitHub's `paths:` reads it: [id] in a Next.js route would be a set of characters there. */
const literal = (path: string) => path.replace(/[*?+[\]!]/g, "\\$&");

export interface Workflow {
  text: string;
  /** The app's files the tests read: prompts, tools, schemas, and the files those import. */
  files: string[];
  /** The secrets the models need. */
  secrets: string[];
  /** Models that can't run there. */
  local: string[];
  /** Models that need a login to Google Cloud, which is a step only the user can write. */
  google: string[];
  /** Commands that run the app itself, which can't be compared with another branch. */
  apps: string[];
}

/**
 * A GitHub workflow that runs the tests on pull requests that can change an answer. Which files can is known exactly: they are
 * the ones that are read to put the prompts together, also a constant imported from another file.
 */
export async function githubWorkflow(testFolders: string[], settings: { model?: string; judgeModel?: string; file?: string; prefix?: string } = {}): Promise<Workflow> {
  // GitHub reads paths from the repo's top folder; prefix is where this project is in it, "apps/bot/"
  const prefix = settings.prefix ?? "";
  const read = new Set<string>();
  const appFolders = new Set<string>();
  const models = new Set<string>();
  const inProject = (path: string) => relative(".", resolve(path)).split(sep).join("/");
  for (const file of await findSuiteFiles(testFolders)) {
    const suite = parseSuite(await readFile(file, "utf8"), file, {
      read: (path, encoding = "utf8") => {
        const text = readFileSync(path, encoding);
        read.add(inProject(path));
        return text;
      },
    });
    for (const path of suite.appFiles ?? []) ((await stat(path).catch(() => undefined))?.isDirectory() ? appFolders : read).add(inProject(path));
    for (const model of [suite.model ?? settings.model, suite.judgeModel ?? settings.judgeModel]) if (model) models.add(model);
  }
  const folders = testFolders.map((f) => inProject(f)).map((f) => (/\.ya?ml$/.test(f) ? f : f ? `${f}/**` : "**"));
  const inFolders = (file: string) => folders.some((f) => f === "**" || (f.endsWith("/**") && file.startsWith(f.slice(0, -2))));
  const files = [...read].filter((file) => !inFolders(file)).sort();
  const providers = [...new Set([...models].map((m) => m.split(":")[0]))];
  const secrets = providers.flatMap((p) => KEYS[p] ?? []);
  const packages = [...new Set([...models].flatMap((m) => packageOf(m) ?? []))].sort();
  const paths = [...(settings.file ? [literal(settings.file)] : []), ...folders, ...[...appFolders].sort().map((f) => (f ? `${literal(f)}/**` : "**")), ...files.map(literal)].map((p) => literal(prefix) + p);
  const text = `# Tests the prompts on every pull request that can change an answer, and comments what got worse.
${WRITTEN_BY} Run it again after a test points at a new file, to update paths.
name: Prompts
on:
  pull_request:
    paths:
${paths.map((p) => `      - ${JSON.stringify(p)}`).join("\n")}
permissions:
  contents: read
  pull-requests: write # to post the comment
jobs:
  prompts:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: actions/cache@v4 # reuses answers between runs, so unchanged cases are free
        with:
          path: ${prefix}.regressly/cache
          key: regressly-\${{ github.head_ref }}-\${{ github.sha }}
          restore-keys: regressly-
${packages.length ? `      - run: npm install --no-save ${packages.join(" ")} # Claude on a cloud needs it\n${prefix ? `        working-directory: ${prefix.replace(/\/$/, "")}\n` : ""}` : ""}      - uses: TejasSinha12/regressly@main
${prefix ? `        with: { working-directory: ${prefix.replace(/\/$/, "")} }\n` : ""}${secrets.length ? `        env:\n${secrets.map((s) => `          ${s}: \${{ secrets.${s} }}`).join("\n")}\n` : ""}`;
  return { text, files, secrets, local: [...models].filter((m) => m.startsWith("ollama:")), google: [...models].filter((m) => m.startsWith("vertex:")), apps: [...models].filter(isExec) };
}
