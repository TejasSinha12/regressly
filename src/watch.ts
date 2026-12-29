import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Folders that hold what tools write or install, not the app's own code. */
const NOT_CODE = new Set(["node_modules", "__pycache__", "venv", "dist", "build", "target", "coverage"]);

/** More files than this are not one app's code, and looking at each a few times a second would keep the disk busy. */
export const MOST_FILES = 2000;

/** Every file in these files and folders, without hidden ones and what tools make. Undefined when they are too many. */
export async function filesIn(paths: string[]): Promise<string[] | undefined> {
  const out = new Set<string>();
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (out.size > MOST_FILES) return;
      if (entry.name.startsWith(".") || NOT_CODE.has(entry.name)) continue;
      if (entry.isDirectory()) await walk(join(folder, entry.name));
      else if (entry.isFile()) out.add(join(folder, entry.name));
    }
  };
  for (const path of paths) {
    if ((await stat(path).catch(() => undefined))?.isDirectory()) await walk(path);
    // one that isn't there yet counts when it is made
    else out.add(path);
  }
  return out.size > MOST_FILES ? undefined : [...out];
}

/** What a file looks like now. A file that isn't there has a look too, so making it counts as a change. */
async function look(file: string): Promise<string> {
  const info = await stat(file).catch(() => undefined);
  return info ? `${info.mtimeMs} ${info.size}` : "none";
}

/**
 * Wait until one of the files changes, is made or is deleted, and give the ones that did. `list` is asked again each time, so a
 * new test file is seen. A file saved after `since`, while the last run was still going, counts at once.
 *
 * The app's own files, `isApp`, count only when they change after the run: an app that writes a log or a database next to its
 * code while it answers would otherwise start the next run itself, again and again.
 *
 * The files are looked at a few times a second instead of with fs.watch, which misses editors that save by putting a
 * new file in the old one's place, and works differently on every system. These are a handful of files, not a whole project.
 */
export async function nextChange(list: () => Promise<string[]>, since: number, every = 300, isApp: (file: string) => boolean = () => false): Promise<string[]> {
  const before = new Map<string, string>();
  const changed = new Set<string>();
  for (const file of await list()) {
    const now = await look(file);
    before.set(file, now);
    if (Number(now.split(" ")[0]) > since && !isApp(file)) changed.add(file);
  }
  for (;;) {
    await new Promise((done) => setTimeout(done, every));
    let moved = false;
    const files = await list();
    for (const file of new Set([...before.keys(), ...files])) {
      const now = await look(file);
      if (now === before.get(file)) continue;
      before.set(file, now);
      changed.add(file);
      moved = true;
    }
    // "save all" writes several files, one after the other: wait until they are quiet
    if (changed.size && !moved) return [...changed].sort();
  }
}
