import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { TYPES } from "../src/checks.js";

const examples = readdirSync("examples", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("README.md") && !f.includes("node_modules")).map((f) => join("examples", f));
const pages = ["README.md", "CHANGELOG.md", ...readdirSync("docs").map((f) => join("docs", f)), ...examples];

/** A page without its code blocks, where # is a comment and [a](b) an example. */
const prose = (file: string) => readFileSync(file, "utf8").replace(/^[ \t]*```[\s\S]*?^[ \t]*```/gm, "");
/** The anchors GitHub gives a page's headings. */
const anchors = (file: string) => [...prose(file).matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, "").replace(/ /g, "-"));

describe("the documentation", () => {
  it.each(pages)("%s has no broken link", (page) => {
    for (const [, target] of prose(page).replace(/`[^`\n]*`/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target)) continue;
      const [path, anchor] = target.split("#");
      const file = path ? join(dirname(page), path) : page;
      expect(existsSync(file), `${page} links to ${target}`).toBe(true);
      if (anchor) expect(anchors(file), `${page} links to ${target}`).toContain(anchor);
    }
  });

  it("explains every check", () => {
    const text = readFileSync("docs/checks.md", "utf8");
    for (const type of TYPES) expect(text, type).toContain(`\`${type}`);
  });
});
