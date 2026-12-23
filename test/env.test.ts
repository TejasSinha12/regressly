import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.js";

describe(".env files", () => {
  it("sets what is missing, keeps what is set, and skips empty values", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "regressly-env-")), ".env");
    await writeFile(file, "# keys\nA_KEY=\"from file\"\nexport B_KEY=b\nSET=file\nEMPTY=\n");
    const env: NodeJS.ProcessEnv = { SET: "shell" };
    expect(await loadEnv(file, env)).toBe(true);
    expect(env).toEqual({ A_KEY: "from file", B_KEY: "b", SET: "shell" });
    expect(await loadEnv(file + ".missing", env)).toBe(false);
  });
});
