import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Where each coding agent reads its instructions, and which of this package's files goes there. */
const AGENTS: Record<string, { from: string; to: string; shared?: boolean }> = {
  claude: { from: "skills/regressly/SKILL.md", to: ".claude/skills/regressly/SKILL.md" },
  cursor: { from: "agents/cursor/regressly.mdc", to: ".cursor/rules/regressly.mdc" },
  // AGENTS.md is the project's own file with everything else in it, so only a marked section of it is ours
  codex: { from: "agents/AGENTS.md", to: "AGENTS.md", shared: true },
};

export const AGENT_NAMES = Object.keys(AGENTS);

const START = "<!-- regressly:start (written by regressly init --agent codex; run it again to update) -->";
const END = "<!-- regressly:end -->";

/** AGENTS.md with regressly's section added at the end, or replaced where it was. undefined: a copy pasted by hand is there. */
export function withSection(file: string, section: string): string | undefined {
  const block = `${START}\n${section.trim()}\n${END}`;
  const start = file.indexOf("<!-- regressly:start");
  const end = file.indexOf(END, start);
  if (start >= 0 && end >= 0) return file.slice(0, start) + block + file.slice(end + END.length);
  const heading = section.trim().split("\n")[0];
  if (start >= 0 || file.split(/\r?\n/).includes(heading)) return undefined;
  return file.trim() ? `${file.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

/**
 * Put the instructions that teach a coding agent to write and keep up the tests where that agent reads them, in the
 * project folder. Running it again updates them to this version of regressly. Returns a line about what was done.
 */
export async function installAgent(agent: string, root: string, dir = "."): Promise<string> {
  const { from, to, shared } = AGENTS[agent];
  const path = join(dir, to);
  const text = await readFile(join(root, from), "utf8");
  const old = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const next = shared ? withSection(old ?? "", text) : text;
  if (next === undefined) return `${to} already has regressly's instructions, added by hand. Left alone; remove them and run this again to keep them up to date.`;
  if (next === old) return `${to} is up to date`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, next);
  return `${old === undefined ? "Created" : "Updated"} ${to}`;
}
