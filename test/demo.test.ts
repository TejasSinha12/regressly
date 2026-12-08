import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const exec = promisify(execFile);

// the demo is recorded for the README, so it must keep working as the CLI changes
describe("scripts/demo.sh", () => {
  it("runs end to end on echo and shows the regression", async () => {
    const { stdout } = await exec("bash", [resolve("scripts/demo.sh")], { env: { PATH: process.env.PATH, DEMO_PAUSE: "0", NO_COLOR: "1" } });
    expect(stdout).toContain("$ regressly test --out .regressly/baseline.json");
    expect(stdout).toContain("All cases passed.");
    expect(stdout).toContain("✗ refund policy passed before, fails now");
    expect(stdout.trimEnd().endsWith("Quality dropped. Failing.")).toBe(true);
    expect(stdout).not.toContain("\x1b[");
  });
});
