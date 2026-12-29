import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fingerprint } from "./attach.js";
import type { Completion, Request } from "./providers.js";

/**
 * Saved answers, so an unchanged case (same model, same prompt, same settings) never pays for a second call.
 * Change anything that reaches the model and the key changes, so the case runs for real again.
 */
export interface AnswerCache {
  get(key: string): Promise<Completion | undefined>;
  set(key: string, answer: Completion): Promise<void>;
}

/** The key for one model call. `round` keeps the answers of `--repeat` runs apart. */
export function cacheKey(model: string, request: Request, round = 0, server?: string): string {
  const parts: unknown[] = [model, request.system ?? null, request.prompt, request.temperature, request.maxTokens, request.effort ?? null, round];
  // added only when there is one, so answers saved before chat history existed keep their keys
  if (request.history?.length) parts.push(request.history.map(({ attachments, ...turn }) => (attachments?.length ? { ...turn, attachments: attachments.map(fingerprint) } : turn)));
  // same for tools: a changed tool name, description or schema is a new question for the model
  if (request.tools?.length) parts.push({ tools: request.tools });
  if (request.attachments?.length) parts.push({ attachments: request.attachments.map(fingerprint) });
  if (request.toolResults?.length) parts.push({ toolResults: request.toolResults });
  if (request.outputSchema) parts.push({ outputSchema: request.outputSchema });
  // and for a server the user chose: "openai:local-model" may be a different model on each one
  if (server) parts.push({ server });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Where the answer for a key is kept. */
export const answerFile = (key: string, dir = join(".regressly", "cache")) => join(dir, key.slice(0, 2), `${key}.json`);

/**
 * One small JSON file per answer under `dir` (default .regressly/cache). Unreadable files count as a miss. An answer
 * that can't be saved (a full disk, a read-only folder) is still a good answer, so the run goes on without saving:
 * `onSaveError` hears about the first one.
 */
export function fileCache(dir = join(".regressly", "cache"), onSaveError?: (error: Error) => void): AnswerCache {
  let failed = false;
  const path = (key: string) => answerFile(key, dir);
  return {
    async get(key) {
      try {
        const data = JSON.parse(await readFile(path(key), "utf8")) as Completion;
        if (typeof data?.text !== "string") return undefined;
        // the file's time says when the answer was last used, for `regressly cache clear --unused`
        const now = new Date();
        await utimes(path(key), now, now).catch(() => {});
        return data;
      } catch {
        return undefined;
      }
    },
    async set(key, answer) {
      const file = path(key);
      try {
        await mkdir(join(dir, key.slice(0, 2)), { recursive: true });
        // write then rename, so a run stopped halfway never leaves a broken answer behind
        const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
        await writeFile(temp, JSON.stringify(answer));
        await rename(temp, file);
      } catch (error) {
        if (!failed) onSaveError?.(error as Error);
        failed = true;
      }
    },
  };
}

export interface CacheContents {
  answers: number;
  bytes: number;
}

/** The files regressly writes in its cache, and only those: whatever else is in the folder is not ours to count or delete. */
const OURS = /^[0-9a-f]{64}\.json(\.\d+\.[0-9a-f-]+\.tmp)?$/;

/**
 * What the cache holds, or what `remove` deleted from it: every answer, or those not used for `unusedDays` days.
 * A cache that isn't there is empty.
 */
export async function cacheContents(options: { dir?: string; remove?: boolean; unusedDays?: number } = {}): Promise<CacheContents> {
  const { dir = join(".regressly", "cache"), remove = false, unusedDays } = options;
  const before = unusedDays === undefined ? Infinity : Date.now() - unusedDays * 24 * 60 * 60 * 1000;
  const list = (path: string) =>
    readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  const total: CacheContents = { answers: 0, bytes: 0 };
  for (const folder of await list(dir)) {
    if (!folder.isDirectory() || !/^[0-9a-f]{2}$/.test(folder.name)) continue;
    const at = join(dir, folder.name);
    for (const file of await list(at)) {
      if (!file.isFile() || !OURS.test(file.name)) continue;
      const info = await stat(join(at, file.name)).catch(() => undefined);
      if (!info || info.mtimeMs > before) continue;
      if (remove) await rm(join(at, file.name), { force: true });
      // a .tmp file was left by a run that was stopped: it takes space, but is no answer
      if (file.name.endsWith(".json")) total.answers++;
      total.bytes += info.size;
    }
    // refused, as it should be, when something is still in it
    if (remove) await rmdir(at).catch(() => {});
  }
  return total;
}

/** For tests: a cache that lives in memory. */
export function memoryCache(): AnswerCache & { size(): number } {
  const store = new Map<string, Completion>();
  return {
    async get(key) {
      return store.get(key);
    },
    async set(key, answer) {
      store.set(key, answer);
    },
    size: () => store.size,
  };
}
